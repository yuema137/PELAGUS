/** The failures the engine itself decides. A node may report any other class of its own. */
import type { Failure, InterruptionDetails } from "@pelagus/spec";

type Blame = Failure["blame"];

function failure(cls: string, blame: Blame, retryable: boolean, message: string): Failure {
  return { class: cls, blame, retryable, counts_as_attempt: true, message };
}

export const failures = {
  /** The output is missing, not JSON, or does not satisfy the node's output schema. */
  outputInvalid: (message: string) => failure("output_invalid", "node", true, message),
  /** The program ran past its wall-time limit and was stopped. */
  timeout: (seconds: number) => failure("timeout", "node", true, `stopped after the wall-time limit of ${seconds} s`),
  /** The program exited with an error and gave no failure of its own. */
  driverError: (message: string) => failure("driver_error", "node", true, message),
  /** The program could not be started; retrying cannot help. */
  cannotStart: (message: string) => failure("driver_error", "environment", false, message),
  /** The input does not satisfy the node's input schema; nothing ran. */
  inputInvalid: (message: string) => ({ ...failure("input_invalid", "environment", false, message), counts_as_attempt: false }),
  /** Content handed in by reference is missing or changed; the attempt was refused before anything ran. */
  referenceMismatch: (message: string): Failure => ({ ...failure("reference_mismatch", "infrastructure", false, message), counts_as_attempt: false }),
  /** The caller that drove a run from outside ended it as failed, in its own words. */
  stoppedByOrchestrator: (message: string) => failure("stopped_by_orchestrator", "environment", false, message),
  /** A team ended without a delivery to its output. */
  noOutput: (message: string, blame: Blame) => failure("no_output", blame, false, message),
  /** The engine stopped the attempt when the run was stopped from outside. Uses no attempt; the work may run again. */
  interrupted: (reason: string, group: InterruptionDetails["group"]): Failure => ({
    ...failure("interrupted", "infrastructure", true, `stopped by the engine: ${reason}`),
    counts_as_attempt: false,
    details: { interruption: "stopped", group },
  }),
  /** A resume found the attempt open after its engine died; `found` says what became of its processes. Uses no attempt. */
  foundUnfinished: (found: string, group: InterruptionDetails["group"]): Failure => ({
    ...failure("interrupted", "infrastructure", true, `the engine stopped while this attempt was running; it may have run to completion. ${found}`),
    counts_as_attempt: false,
    details: { interruption: "found_unfinished", group },
  }),
};

/** Classes a node may not report itself, and why. */
export const ENGINE_CLASSES: Record<string, string> = {
  halt: "is reserved and not supported yet",
  interrupted: "is the engine's own: only the engine can say an attempt was interrupted",
};
