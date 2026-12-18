/**
 * PELAGUS core types: node, hyperedge, team, journal, records, and the forms
 * of a run driven from outside.
 *
 * Each type is defined once with TypeBox. The same definitions give TypeScript
 * types for the engine, and JSON Schema (see `schemas/`) for coding agents and
 * plugins in any language.
 */
import { CanonicalHyperedge, Hyperedge } from "./hyperedge.js";
import { JournalEntry } from "./journal.js";
import { NodeDefinition } from "./node.js";
import { Actor, CallResult, Describe, Refusal, Status, VerifyResult } from "./orchestrate.js";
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
export * from "./journal.js";
export * from "./node.js";
export * from "./orchestrate.js";
export * from "./records.js";
export * from "./team.js";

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
  "journal-entry": JournalEntry,
  actor: Actor,
  "call-result": CallResult,
  status: Status,
  describe: Describe,
  refusal: Refusal,
  verify: VerifyResult,
} as const;
