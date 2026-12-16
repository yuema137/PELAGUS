/** The failures the engine itself decides. A node may report any other class of its own. */
import type { Failure } from "@pelagus/spec";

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
  /** A team ended without a delivery to its output. */
  noOutput: (message: string, blame: Blame) => failure("no_output", blame, false, message),
};
