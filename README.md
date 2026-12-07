# PELAGUS

**P**hysics **E**xploration through **L**LM **A**gents with **G**raphs of **U**nified **S**cientific Capabilities

*Composable agent teams for experimental physics.*

*Searching for the unseen in an ocean of data.*

PELAGUS is a framework for building teams of AI agents that help scientific
collaborations with work such as simulation and data analysis. You build a team the way you
would staff a project: first decide who is on the team, then decide how they
work together. PELAGUS keeps every hand-off checkable by machines and readable
by people.

> **Status:** early development. Teams of deterministic nodes run today; LLM
> nodes, human mirrors and the dashboard are not built yet.

![PELAGUS at a glance](docs/figures/out/fig1-overview.svg)

## The basic idea

- **Nodes are the team roles.** Each node declares what it takes in and what it
  hands back, field by field, each field required or optional. The work is done
  by an LLM agent, by an ordinary program (a script, a simulation, a batch job),
  or by a person who stands in for the node.
- **Contracts are how roles cooperate.** A contract can join one role to one,
  one to many (hand out ideas), or many to one (collect results). It first
  checks that what arrives fits what the next role expects, and only then
  decides what to do with it, for example keep the best of three proposals.
- **Some nodes run other nodes.** Leaf nodes do the work and never call anyone.
  A non-leaf node holds a small team of its own and decides who goes next,
  either in a fixed order written in advance or by an agent choosing as it goes.
- **Every hand-off is an artifact with a human mirror.** The artifact is the
  complete record agents work from: consistent terms, evidence you can trace.
  Its mirror explains the same facts for people, and is checked against the
  artifact before anyone approves it.

## An example

Suppose a collaboration wants new ideas for a simulation study. A planner node
hands the question to three explorer agents (one to many). Their proposals go
through a contract that rejects any proposal missing required fields, then
keeps the most promising one (many to one). A deterministic node runs the
simulation it describes, and an analyst agent summarizes the result. A member
of the collaboration reads the human mirror of that summary on the dashboard
and approves it before anything builds on it.

A runnable, synthetic version of this pattern, with simple programs instead of
agents, is in [`examples/best-of-three`](examples/best-of-three).

## PELAGUS and collaboration instances

PELAGUS itself is general: it is not tied to any field or experiment, and it
contains only small synthetic examples, never a collaboration's data. Each
collaboration builds its own instance on top of it, in a separate repository,
much as straxen builds on strax:

- **PELAGUS** provides the framework: nodes, contracts, artifacts, the engine
  and the dashboard.
- **A collaboration's instance**, such as `pelagus-xe` for XENON, provides
  ready-made template nodes and contracts, for example a simulation agent or a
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

## License

[MIT](LICENSE).
