/**
 * PELAGUS core types: node, hyperedge, team and records.
 *
 * Each type is defined once with TypeBox. The same definitions give TypeScript
 * types for the engine, and JSON Schema (see `schemas/`) for coding agents and
 * plugins in any language.
 */
import { CanonicalHyperedge, Hyperedge } from "./hyperedge.js";
import { NodeDefinition } from "./node.js";
import {
  CombineProgramOutput,
  DistributeProgramOutput,
  FiringRecord,
  InvocationRecord,
  InvocationResult,
  RunRecord,
  SelectProgramOutput,
  Verdict,
} from "./records.js";

export * from "./common.js";
export * from "./hyperedge.js";
export * from "./node.js";
export * from "./records.js";
export * from "./team.js";
export * from "./legacy.js";

/** Every exported schema, keyed by the file name it is written to under `schemas/`. */
export const schemas = {
  node: NodeDefinition,
  hyperedge: Hyperedge,
  "canonical-hyperedge": CanonicalHyperedge,
  result: InvocationResult,
  verdict: Verdict,
  "combine-program-output": CombineProgramOutput,
  "select-program-output": SelectProgramOutput,
  "distribute-program-output": DistributeProgramOutput,
  "invocation-record": InvocationRecord,
  "firing-record": FiringRecord,
  "run-record": RunRecord,
} as const;
