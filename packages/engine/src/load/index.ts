/**
 * Loading a node manifest into one checked definition. Every problem in every
 * file the manifest uses is collected and reported at once.
 */
import { ConfigError } from "../errors.js";
import type { LoadedNode } from "../model.js";
import { createValidator } from "../validate.js";
import type { LoadContext } from "./context.js";
import { loadNodeFile } from "./node.js";
import { type CommandSources, Findings, formatProblem, type LoosePoint, type Note, type Problem } from "./problems.js";

export { type CommandSources, formatProblem, type LoosePoint, type Note, type Problem } from "./problems.js";

export interface LoadResult {
  /** Present only when there are no problems. */
  node?: LoadedNode;
  problems: Problem[];
  loose: LoosePoint[];
  /** What a team with no scheduler of ours does that a scheduled team may not. */
  information: Note[];
  /** The effective sources of every command in the manifest and the nodes it uses. */
  sources: CommandSources[];
}

export function loadManifest(path: string): LoadResult {
  const findings = new Findings();
  const ctx: LoadContext = {
    findings,
    validator: createValidator(),
    schemaFiles: new Map(),
    schemaIds: new Map(),
    cache: new Map(),
    stack: [],
    loadNode: (child, ref) => loadNodeFile(child, ctx, ref),
  };
  const node = loadNodeFile(path, ctx);
  const ok = node !== undefined && findings.problems.length === 0;
  return { ...(ok ? { node } : {}), problems: findings.problems, loose: findings.loose, information: findings.information, sources: findings.sources };
}

/** Loads a manifest, or throws one ConfigError listing every problem. */
export function loadManifestOrThrow(path: string): LoadedNode {
  const result = loadManifest(path);
  if (result.node) return result.node;
  const lines = result.problems.map(formatProblem);
  throw new ConfigError(`${result.problems.length} problem(s) in ${path}:\n  ${lines.join("\n  ")}`, result.problems);
}
