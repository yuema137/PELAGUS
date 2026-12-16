/** Types shared by the stages of a firing. */
import type { Failure, SourceState } from "@pelagus/spec";
import type { ProcessGroups } from "../process.js";
import type { RunStore } from "../store.js";
import type { SchemaValidator } from "../validate.js";

/** Why something did not happen, traced to where it began; used to name a team's first cause. */
export interface Cause {
  path: string;
  message: string;
  blame: Failure["blame"];
}

/** What a tail's source looks like when the hyperedge fires. */
export interface Source {
  state: SourceState;
  value?: unknown;
  /** Id of the source's invocation record. */
  record?: string;
  failure?: Failure;
  /** For a source that did not succeed: the first cause. */
  cause?: Cause;
}

/** Where stage programs of one firing run. */
export interface StageContext {
  store: RunStore;
  /** Hyperedge path, e.g. best-of-three/keep-most-precise. */
  path: string;
  /** Directory the commands run in: the team manifest's. */
  dir: string;
  validator: SchemaValidator;
  groups: ProcessGroups;
}

/** A problem with a stage's declaration, found when the team loads; `at` is its place relative to the stage. */
export interface StageProblem {
  message: string;
  fix: string;
  at?: string[];
}

/** A stage could not do its work. It fails the firing; it is never read as "no". */
export class StageError extends Error {
  override name = "StageError";
}
