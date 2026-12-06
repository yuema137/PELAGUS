# pelagus-sdk (Python)

A thin helper for writing PELAGUS nodes and plugins in Python. Nodes do not need
it — any program that reads its input and writes output in the declared format
can be a node — but it removes the boilerplate:

- Pydantic models generated from a node's schema;
- a standard entry point that reads input, validates output and reports errors;
- a local runner to test one node without starting the engine.

Status: empty skeleton.
