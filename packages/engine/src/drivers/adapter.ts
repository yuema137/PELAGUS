/**
 * The driver adapter interface. A driver kind is one adapter: it runs one
 * attempt and reports what happened. The engine, not the adapter, decides the
 * final state from that report (see `invoke.ts`).
 */
import type { Failure, InvocationRecord, InvocationState } from "@pelagus/spec";
import type { Cause } from "../firing/types.js";
import type { StopState } from "../interrupt.js";
import type { LoadedNode } from "../model.js";
import type { ProcessGroups } from "../process.js";
import type { RunStore } from "../store.js";

/** One attempt of one invocation, as handed to an adapter. */
export interface Attempt {
  node: LoadedNode;
  /** Node instance path, e.g. best-of-three/sim-a. */
  path: string;
  attempt: number;
  input: unknown;
  /** Work directory holding invocation.json, input.json and files/. */
  work: string;
}

export type Evidence = InvocationRecord["evidence"];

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
  /** Id of the firing record whose delivery causes this invocation. */
  firing?: string;
}

export interface InvocationOutcome {
  state: InvocationState;
  output?: unknown;
  failure?: Failure;
  /** For a failure that began elsewhere: where it began. */
  cause?: Cause;
  /** Id of the record of the last attempt. */
  record: string;
}

/** What the engine offers an adapter: the run store, a log, and invocation of other node instances (for teams). */
export interface Engine {
  store: RunStore;
  /** The process groups this run has started, so an interruption can stop them. */
  groups: ProcessGroups;
  /** Set when the run is being stopped; no attempt or firing begins or is recorded afterwards. */
  stop: StopState;
  log(line: string): void;
  invoke(request: InvocationRequest): Promise<InvocationOutcome>;
}

export interface DriverAdapter {
  kind: string;
  run(attempt: Attempt, engine: Engine): Promise<DriverReport>;
}
