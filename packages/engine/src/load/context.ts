/** State of one load, passed down through nested teams. */
import type { LoadedNode } from "../model.js";
import type { Findings } from "./problems.js";
import type { Reference } from "./read.js";

export interface LoadContext {
  findings: Findings;
  /** Definitions already loaded in this load, by absolute path. */
  cache: Map<string, LoadedNode | undefined>;
  /** Absolute paths of the teams being loaded, outermost first; used to find a team that uses itself. */
  stack: string[];
  /** Loads a node definition named by a team; passed in so the team loader does not import the node loader. */
  loadNode(path: string, ref: Reference): LoadedNode | undefined;
}
