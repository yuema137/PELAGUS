/**
 * PELAGUS engine: loads a team of nodes and contracts, runs non-leaf nodes,
 * applies each contract's compatibility and decision layers, and records the
 * resulting artifacts.
 */
export { runTeam, type RunOptions, type RunResult } from "./run.js";
export { loadNode, type LoadedNode } from "./load.js";
export { validate, type ValidationResult } from "./validate.js";
export { ConfigError, ExecutionError, RejectedError } from "./errors.js";
