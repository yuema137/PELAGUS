/**
 * The driver adapter interface. A driver kind is one adapter: it runs one
 * attempt and reports what happened. The engine, not the adapter, decides the
 * final state from that report and records it (see `invoke.ts`).
 */
import type { Failure, InvocationEnded, InvocationState } from "@pelagus/spec";
import type { Faults } from "../faults.js";
import type { Cause } from "../firing/types.js";
import type { Identity } from "../identity/documents.js";
import type { EndedAttempt } from "../journal/attempts.js";
import type { StopState } from "../interrupt.js";
import type { LiveTeam } from "../journal/differential.js";
import type { AttemptLines, RunModel, TeamAttempt } from "../journal/model.js";
import type { LoadedNode } from "../model.js";
import type { ProcessGroups } from "../process.js";
import type { RunDirectory } from "../run-dir.js";

/** One attempt of one invocation, as handed to an adapter. */
export interface Attempt {
  node: LoadedNode;
  /** Invocation path, e.g. best-of-three/sim-a. */
  path: string;
  attempt: number;
  input: unknown;
  /** Work directory holding invocation.json, input.json and files/. */
  work: string;
  /** Digest of this attempt's invocation_started entry: its token, and the parent of a team's members. */
  started: string;
  /** For a team attempt a resume continues in place: the run model and the attempt as the journal holds it. */
  resume?: { model: RunModel; team: TeamAttempt };
}

export type Evidence = InvocationEnded["evidence"];

export interface DriverReport {
  /** The driver's result (the content of result.json, or built by the adapter), not yet validated. */
  result?: unknown;
  /** A failure the engine observed itself (could not start, timeout, exit code); it wins over `result`. */
  failure?: Failure;
  /** For a failure that began elsewhere (a team's member, say): where it began, so callers can name it. */
  cause?: Cause;
  evidence: Evidence;
}

export interface InvocationRequest {
  node: LoadedNode;
  path: string;
  input: unknown;
  attempts: number;
  /** Id of the firing whose delivery causes this invocation; null for the root, and for an input supplied from outside. */
  firing: string | null;
  /** Digest of the invocation_started entry of the team attempt this belongs to; null for the root. */
  parent: string | null;
  /** For an invocation that continues after a resume: what is recorded of it. */
  prior?: PriorAttempts;
  /** For a use asked for from outside: what each attempt's start records of the call. */
  asked?: Asked;
}

/**
 * What a caller from outside asked with, written on the entries of its use:
 * who (the digest of its actor document), the reason it stated, its key and
 * the digest of its call's identity, and for an invocation the fields it set
 * on the delivery. A team run writes none of them.
 */
export interface Asked {
  by: string;
  stated_reason?: string;
  key?: string;
  call: string;
  set?: Record<string, unknown>;
}

/**
 * What is recorded of an invocation a resume continues: how its counted
 * attempts ended (they decide whether another follows, and use the budget),
 * how many attempts are recorded at its path (excluded ones too, so numbering
 * continues after them), and the team attempt it left open, which continues
 * in place before any new attempt.
 */
export interface PriorAttempts {
  history: EndedAttempt[];
  recorded: number;
  open?: { attempt: AttemptLines; team: TeamAttempt; model: RunModel };
}

export interface InvocationOutcome {
  state: InvocationState;
  output?: unknown;
  failure?: Failure;
  /** For a failure that began elsewhere: where it began. */
  cause?: Cause;
  /** Digest of the invocation_ended entry of the last attempt. */
  record: string;
}

/** A leaf attempt that started and has not ended, so a stop can close it. */
export interface RunningAttempt {
  path: string;
  attempt: number;
  /** Its work directory, whose logs a stop keeps once the attempt's group is gone. */
  work: string;
}

/** What the engine offers an adapter and the firing code: the run, its definitions, its processes and its live state. */
export interface Engine {
  run: RunDirectory;
  identity: Identity;
  /** The process groups this run has started, so an interruption can stop them. */
  groups: ProcessGroups;
  /** Set when the run is being stopped; no attempt or firing begins or is recorded afterwards. */
  stop: StopState;
  /** Leaf attempts that started and have not ended, by token. */
  running: Map<string, RunningAttempt>;
  /** The live state of each team attempt, by token. */
  teams: Map<string, LiveTeam>;
  faults: Faults;
  /** Set with the differential check on: compares the journal with the live state now. */
  checkJournal?: () => void;
  log(line: string): void;
  invoke(request: InvocationRequest): Promise<InvocationOutcome>;
}

export interface DriverAdapter {
  kind: string;
  /**
   * What a resume does with an attempt of this kind that its dead engine left
   * open: close it as interrupted and start a new attempt (a program, whose
   * process died or is stopped), or continue it in place (a team, whose
   * finished members stand).
   */
  onInterrupted: "new-attempt" | "continue";
  run(attempt: Attempt, engine: Engine): Promise<DriverReport>;
}
