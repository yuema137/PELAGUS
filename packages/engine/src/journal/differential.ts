/**
 * The differential check: the state rebuilt from the journal must equal the
 * engine's live state. Both are projected to the same shape: per team
 * attempt, the hyperedges fired, each instance that is no longer pending
 * with its state and output, and what reached the team's output. Turned on
 * by `RunOptions.differential` (the tests do); the engine checks before each
 * append and once at the end, when every live update of the entries so far
 * has been made.
 */
import { isDeepStrictEqual } from "node:util";
import type { RunModel } from "./model.js";

export interface TeamProjection {
  fired: string[];
  instances: Record<string, { state: string; output?: unknown }>;
  output?: { value: unknown };
}

/** Per team attempt, by the digest of its invocation_started entry. */
export type Projection = Record<string, TeamProjection>;

/** A team attempt as the engine holds it while it runs. */
export interface LiveTeam {
  project(): TeamProjection;
}

export class DifferentialMismatch extends Error {
  override name = "DifferentialMismatch";
}

export function projectModel(model: RunModel): Projection {
  const projection: Projection = {};
  for (const [digest, team] of model.teams) {
    const instances: TeamProjection["instances"] = {};
    for (const [id, outcome] of team.instances) instances[id] = { state: outcome.state, ...(outcome.output !== undefined ? { output: outcome.output } : {}) };
    projection[digest] = { fired: [...team.firings.keys()].sort(), instances, ...(team.output ? { output: { value: team.output.value } } : {}) };
  }
  return projection;
}

export function compareProjections(journal: Projection, live: Projection): void {
  if (isDeepStrictEqual(journal, live)) return;
  throw new DifferentialMismatch(`the state rebuilt from the journal differs from the engine's: journal ${JSON.stringify(journal)}, engine ${JSON.stringify(live)}`);
}
