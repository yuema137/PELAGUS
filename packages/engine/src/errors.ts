/** Error classes that keep the three kinds of failure apart. */
import type { Problem } from "./load/problems.js";

/** A manifest or schema file is malformed. Nothing ran. Carries every problem found. */
export class ConfigError extends Error {
  override name = "ConfigError";
  constructor(
    message: string,
    readonly problems: Problem[] = [],
  ) {
    super(message);
  }
}

/** A node's program could not run or exited with a non-zero code. */
export class ExecutionError extends Error {
  override name = "ExecutionError";
}

/** An output was rejected and the enclosing node's reject policy says to fail. */
export class RejectedError extends Error {
  override name = "RejectedError";
  constructor(
    message: string,
    readonly artifact: string,
    readonly reasons: string[],
  ) {
    super(message);
  }
}
