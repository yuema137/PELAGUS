/** State of one load, passed down through nested teams. */
import type { LoadedNode } from "../model.js";
import type { SchemaValidator } from "../validate.js";
import type { Findings } from "./problems.js";

export interface LoadContext {
  findings: Findings;
  /** The validator of this load; the run of the loaded team uses it too. */
  validator: SchemaValidator;
  /** Schema files already read in this load, by absolute path, so each is one object compiled once. */
  schemaFiles: Map<string, object>;
  /** The schema each `$id` names in this load, and where it was first met. */
  schemaIds: Map<string, { schema: object; place: string }>;
  /** Definitions already loaded in this load, by absolute path. */
  cache: Map<string, LoadedNode | undefined>;
  /** Absolute paths of the teams being loaded, outermost first; used to find a team that uses itself. */
  stack: string[];
  /** Loads a node definition named by a team; passed in so the team loader does not import the node loader. */
  loadNode(path: string, ref: Reference): LoadedNode | undefined;
}

/** Where a file was named, so a missing file is reported at the reference. */
export interface Reference {
  file: string;
  at: string;
}
