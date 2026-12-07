# @pelagus/engine

The runtime that runs a team. It loads node manifests, lets non-leaf nodes run
their workflow, checks every hand-off through a contract for compatibility
before the contract's decision step, applies the reject policy, and records
every artifact of the run.

Currently supported: deterministic leaf nodes and non-leaf nodes with a
sequential workflow; decision policies `pass-through`, `collect-all` and
`best-by`; reject policies `fail`, `drop` and `retry`.

```bash
npm run pelagus -- run <manifest.yaml> [--input <input.json>] [--runs <dir>]
```

See [`examples/best-of-three`](../../examples/best-of-three) for a complete
team.
