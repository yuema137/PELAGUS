/** The errors raised before a run starts. Failures of a run are records, not errors. */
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
