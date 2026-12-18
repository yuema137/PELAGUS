/**
 * Supplying a whole input to a node instance that a hand-off feeds. The run
 * records its policy when it is opened (`run_started.supply`); every command,
 * `verify` and the pages read the run's own record, never this build's
 * default, so a run says what held for it.
 */
import type { RunModel, TeamAttempt } from "../journal/model.js";
import { teamHyperedges } from "../read-run.js";

/** The policy a run opened now records: a node a hand-off feeds takes its input only from a delivery (one field of which the caller may set). */
export const SUPPLY_TO_FED_INSTANCES = false;

/** The hand-offs that deliver to `instance` in the team attempt, as the definitions in force say. */
export function fedBy(model: RunModel, team: TeamAttempt, instance: string): string[] {
  return teamHyperedges(model, team).flatMap((h) => (h.definition.to.some((head) => head.instance === instance) ? [h.id] : []));
}

/** Whether `instance` may take a whole supplied input in this run: when no hand-off feeds it, or when the run's recorded policy allows it. */
export function takesSupplied(model: RunModel, team: TeamAttempt, instance: string): boolean {
  return fedBy(model, team, instance).length === 0 || model.runStarted.supply?.fed === true;
}
