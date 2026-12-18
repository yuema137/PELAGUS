/**
 * Pages for people, written by the engine from the journal: one for the run
 * (`run.md`), and one beside each record (`mirror.md`): an attempt of a
 * program node, an attempt of a team, a firing of a hand-off. `show` and the
 * view render with these same functions.
 */
import type { AttemptLines } from "../../journal/model.js";
import { isTeamDefinition } from "../../read-run.js";
import type { PageContext } from "./context.js";
import { firingPage } from "./firing.js";
import { invocationPage } from "./invocation.js";
import { runPage, teamPage } from "./run.js";

export { pageContext, type PageContext, runName } from "./context.js";
export { firingPage } from "./firing.js";
export { runPage } from "./run.js";

/** The page of one attempt: a team's or a program node's. */
export function attemptPage(ctx: PageContext, attempt: AttemptLines): string {
  return isTeamDefinition(ctx.model, attempt.started.entry.node) ? teamPage(ctx, attempt) : invocationPage(ctx, attempt);
}

/** Every page of a run: the run's, and each record's by its record id. */
export function renderPages(ctx: PageContext): { run: string; records: Map<string, string> } {
  const records = new Map<string, string>();
  for (const attempt of ctx.model.attempts.values()) {
    if (attempt.ended) records.set(ctx.ids.ofEntry.get(attempt.ended.digest)!, attemptPage(ctx, attempt));
  }
  for (const firing of ctx.model.firings) records.set(ctx.ids.ofFiring.get(firing.entry.id)!, firingPage(ctx, firing));
  return { run: runPage(ctx), records };
}
