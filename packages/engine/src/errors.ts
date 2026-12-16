/** The error raised when a manifest cannot be loaded. Failures of a run are records, not errors. */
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
