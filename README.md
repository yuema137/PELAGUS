# PELAGUS

**P**hysics **E**xploration through **L**LM **A**gents with **G**raphs of **U**nified **S**cientific Capabilities

*Composable agent teams for experimental physics.*

*Searching for the unseen in an ocean of data.*

PELAGUS is a framework for building teams of AI agents that help scientific
collaborations with work such as simulation and data analysis. You build a team the way you
would staff a project: first decide who is on the team, then decide how they
work together. PELAGUS keeps every hand-off checkable by machines and readable
by people.

> **Status:** early development. Teams of program nodes run today, joined by
> hyperedges, checked before they start, and recorded in a journal that can be
> checked afterwards; a run that stopped part way continues from its journal.
> Each run gets plain pages for people, and `pelagus trace` says where a result
> came from. A team's nodes and hand-offs can also be used one step at a time
> from a shell, a Python script or an agent (`pelagus open`, `invoke`, `fire`),
> each step recorded with who asked for it. Agent and human nodes, pages with
> an author's own text and the dashboard are not built yet.

![PELAGUS at a glance](docs/figures/out/fig1-overview.svg)

## The basic idea

- **Nodes are the team roles.** Each node declares what it takes in and what it
  hands back, as a schema. A driver does the work behind that interface: today
  an ordinary program (a script, a simulation, a script that calls an LLM),
  later a coding agent or a person. Changing the driver changes nothing that
  other nodes see.
- **Hyperedges are how roles cooperate.** A hyperedge hands results from some
  nodes to others: one to one, one to many, many to one, or many to many. It
  first admits what may be built on, then decides what each receiver gets, for
  example "rank the three results and keep the best one".
- **A team is a node too.** It lists its members and the hyperedges between
  them, and a scheduler decides which hand-off happens next. Teams can contain
  teams.
- **Everything is recorded.** A run writes a journal as it goes: every run of
  a node and every hand-off, with what came in, what was refused and why, what
  was chosen, and what each receiver got. Every definition and every file is
  named by its digest, so `pelagus verify` can check a finished run without
  running it again. Later, each record gets a human mirror that explains the
  same facts for people.
- **A stopped run goes on where it stopped.** If a run is interrupted (Ctrl-C,
  or the machine kills it), `pelagus resume` continues it from its journal
  without running again what already finished; see
  [continuing a stopped run](packages/engine/README.md#continuing-a-stopped-run).

## An example

Three simulations try to recover the same value with different detector
resolutions, and a fourth node summarizes the most precise one. The team says
this in three hand-offs:

```yaml
hyperedges:
  hand-out: { from: input, to: [sim-a, sim-b, sim-c], with: { ... } }
  keep-most-precise: { from: [sim-a, sim-b, sim-c], to: summarize, require: any, rank: uncertainty, order: min, keep: 1 }
  hand-back: { from: summarize, to: output }
```

The first hands the team's input to all three simulations, each with its own
settings. The second ranks the results that arrived by their uncertainty and
passes the best one on, even if one simulation failed (`require: any`). The
third returns the summary as the team's output. Before anything runs,
`pelagus review` checks that every piece fits.

The same pattern carries over to agents: a planner hands a question to three
explorer agents, their proposals are checked and ranked, and the most promising
one goes on to a simulation. The runnable version above, with simple programs
instead of agents, is in [`examples/best-of-three`](examples/best-of-three).

## PELAGUS and collaboration instances

PELAGUS itself is general: it is not tied to any field or experiment, and it
contains only small synthetic examples, never a collaboration's data. Each
collaboration builds its own instance on top of it, in a separate repository,
much as straxen builds on strax:

- **PELAGUS** provides the framework: nodes, hyperedges, teams, records, the
  engine and the dashboard.
- **A collaboration's instance**, such as `pelagus-xe` for XENON, provides
  ready-made template nodes and teams, for example a simulation agent or a
  data-selection agent, each with a defined knowledge scope.
- **Collaboration members** use those templates directly or extend them with
  their own skills and knowledge, and propose template changes by pull request.

## Repository layout

```
PELAGUS/
├── docs/
│   └── figures/         figure specs, build tool and generated SVGs
├── examples/
│   └── best-of-three/   synthetic team: three runs, keep the best, summarize
└── packages/
    ├── spec/            core types, exported as JSON Schema (TypeScript)
    ├── engine/          runtime that runs a team (TypeScript)
    └── sdk-python/      thin helper for writing nodes in Python
```

Building and testing needs Node.js 22 or newer (the example also needs
Python 3.10 or newer):

```bash
npm install
npm run build
npm test
```

How to run and check a team is in the [engine README](packages/engine); the
forms of nodes, hyperedges and teams are in the [spec README](packages/spec).

## License

[MITNC-1.0](LICENSE).
