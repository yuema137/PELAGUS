/** Types shared by the stages of a firing. */
import type { CanonicalEndpoint, CanonicalStageProgram, Failure, ProgramRun, SourceState, StageProgram } from "@pelagus/spec";
import type { ProcessGroups } from "../process.js";
import type { RunDirectory } from "../run-dir.js";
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
  /** Digest of the entry its value comes from: its invocation_ended, or for `input` the team attempt's invocation_started. */
  record?: string;
  failure?: Failure;
  /** For a source that did not succeed: the first cause. */
  cause?: Cause;
}

/** Where stage programs of one firing run, and where what they wrote is kept for the firing entry. */
export interface StageContext {
  run: RunDirectory;
  /** Hyperedge path, e.g. best-of-three/keep-most-precise. */
  path: string;
  /** Directory the commands run in: the team manifest's. */
  dir: string;
  validator: SchemaValidator;
  groups: ProcessGroups;
  /** Each validator's verdict and each stage program's output, in the order they ran. */
  programs: ProgramRun[];
}

/** What a stage kind's canonical form may need from the loader. */
export interface CanonicalContext {
  /** The hyperedge's tails, in declared order. */
  from: CanonicalEndpoint[];
  /** A stage written as a program, with its sources and wall-time limit written out (the loader knows where it runs). */
  program(authored: StageProgram): CanonicalStageProgram;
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
