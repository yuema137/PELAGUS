/** The errors raised before a run starts, or before a command on a run writes. Failures of a run are records, not errors. */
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

/** The input given for a run cannot be used (it has no canonical form, or names a file that cannot be read). Nothing was created. */
export class InputError extends Error {
  override name = "InputError";
}

/**
 * A command on a run driven from outside that was refused: it wrote nothing
 * (one exception: a run whose root had ended without its closing entry gets
 * that entry first, and the message says so). The message says why and what
 * to do instead.
 */
export class UseRefused extends Error {
  override name = "UseRefused";
  constructor(
    message: string,
    /** The journal line of a closing entry this command added before refusing (see above). */
    readonly closedAt?: number,
  ) {
    super(message);
  }

  /** The journal line of the control entry with which this command recovered the run before refusing; that recovery stands. */
  recoveredAt?: number;
}
