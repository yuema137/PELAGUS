/**
 * The loaded, checked form of a team: what the loader produces and the
 * runtime consumes. Kept apart from both so neither imports the other.
 */
import type { CanonicalHyperedge, NodeDefinition, Schedule } from "@pelagus/spec";
import type { SchemaValidator } from "./validate.js";

/** Endpoint names that stand for the team's own boundary. */
export const BOUNDARY = { input: "input", output: "output" } as const;

/** A node definition with its schemas resolved and its location remembered. */
export interface LoadedNode {
  definition: NodeDefinition;
  /** Absolute path of the manifest file. */
  path: string;
  /** Directory of the manifest; relative paths and commands resolve from here. */
  dir: string;
  /** Resolved input schema; `any` becomes the empty schema. */
  inputSchema: object;
  outputSchema: object;
  /** The validator of the load that produced this node; its schemas are compiled there. */
  validator: SchemaValidator;
  /** Effective sources of a program driver, relative to `dir` (listed, or found in the command); empty for a team. */
  sources: string[];
  /** Present when the driver is a team. */
  team?: LoadedTeam;
}

export interface LoadedInstance {
  id: string;
  node: LoadedNode;
  attempts: number;
}

export interface LoadedHyperedge {
  definition: CanonicalHyperedge;
  /** Schemas every item must satisfy at admit; empty when admit checks no schema. */
  accepts: object[];
  /** Resolved input schema of each head, by head instance id (`output`: the team's output schema). */
  headSchemas: Record<string, object>;
  /** Directory that validator and stage commands run in (the team manifest's). */
  dir: string;
}

export interface LoadedTeam {
  instances: Record<string, LoadedInstance>;
  /** In declared order. */
  hyperedges: LoadedHyperedge[];
  schedule: Schedule;
}
