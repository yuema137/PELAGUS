# @pelagus/spec

The core types of PELAGUS, defined once in TypeScript with TypeBox:

- **node manifest**: a deterministic leaf node, or a non-leaf node with its
  nodes, contracts, workflow and reject policy;
- **contract**: the steps it reads from, optional validators (compatibility
  layer) and a decision policy (decision layer);
- **artifact record** and **run record**: what the engine writes for every run.

The same types are exported as JSON Schema in [`schemas/`](schemas), so coding
agents and plugins in any language read the same definitions. After changing a
type, run `npm run schemas` from the repository root.
