/** Types shared by the stages of a firing. */
import type { CanonicalEndpoint, CanonicalStageProgram, CanonicalValidator, Failure, Item, SourceState, StageProgram, Verdict } from "@pelagus/spec";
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

/** What a stage program must write: its schema, and the expected form in one line, e.g. {"selected": [unit indices]}. */
export interface OutputForm {
  schema: object;
  expected: string;
}

/** The stages that can be written as a program. */
export type ProgramStage = "combine" | "select" | "distribute";

/**
 * How the stages learn what a program says. The engine starts the program
 * and records what it wrote; verification replays what the journal recorded,
 * so recomputing a firing runs no program.
 */
export interface ProgramRunner {
  /** A validator's verdict on one item. */
  verdict(validator: CanonicalValidator, item: Item): Promise<Verdict>;
  /** A stage program's output, checked against `form`. */
  output(stage: ProgramStage, program: CanonicalStageProgram, input: unknown, form: OutputForm): Promise<unknown>;
}

/** What the stages of one firing need besides their spec and their values. */
export interface StageContext {
  /** Hyperedge path, e.g. best-of-three/keep-most-precise. */
  path: string;
  validator: SchemaValidator;
  programs: ProgramRunner;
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
