/**
 * Where a resume starts, read from the run model: for an invocation, the
 * attempts already recorded at its path and the team attempt it left open;
 * for a team attempt that continues in place, the member invocations it left
 * unfinished, in the order the uninterrupted run would have taken them; and
 * for the differential check, the state of every team attempt as the journal
 * holds it.
 */
import type { PriorAttempts } from "../drivers/adapter.js";
import { projectModel, type LiveTeam } from "../journal/differential.js";
import { countedAttempts, endedAttempts, type RunModel, type TeamAttempt } from "../journal/model.js";

/** What is recorded of the invocation at `path`. */
export function recordedInvocation(model: RunModel, path: string): PriorAttempts {
  const all = model.invocations.get(path) ?? [];
  const counted = countedAttempts(all, model);
  const last = counted.at(-1);
  const team = last && !last.ended ? model.teams.get(last.started.digest) : undefined;
  return { recorded: all.length, history: endedAttempts(counted), ...(team ? { open: { attempt: last!, team, model } } : {}) };
}

/** A member invocation a continued team attempt left unfinished. */
export interface UnfinishedMember {
  instance: string;
  path: string;
  /** The firing whose delivery causes it. */
  firing: string;
  input: unknown;
  recorded: PriorAttempts;
}

/**
 * The members to invoke before the scheduler goes on: first the invocation in
 * progress (attempts recorded, not over; one at most, since members run one
 * at a time), then the deliveries no invocation has taken yet, in firing and
 * head order.
 */
export function unfinishedMembers(team: TeamAttempt, model: RunModel): UnfinishedMember[] {
  const inProgress: UnfinishedMember[] = [];
  for (const [path, all] of model.invocations) {
    const counted = countedAttempts(all, model).filter((a) => a.started.entry.parent === team.started.digest);
    const instance = path.slice(team.members.length + 1);
    if (counted.length === 0 || team.instances.has(instance)) continue;
    const started = counted[0]!.started.entry;
    inProgress.push({ instance, path, firing: started.firing!, input: model.value(started, "input"), recorded: recordedInvocation(model, path) });
  }
  const pending = model.pending
    .filter((p) => p.firing.entry.parent === team.started.digest)
    .map((p): UnfinishedMember => {
      const delivery = p.firing.entry.deliveries.find((d) => d.head === p.head && d.status === "delivered")!;
      return { instance: p.head, path: p.path, firing: p.firing.entry.id, input: model.value(delivery, "value"), recorded: recordedInvocation(model, p.path) };
    });
  return [...inProgress, ...pending];
}

/** Every team attempt as the journal holds it now, as fixed live states; a continued attempt replaces its own when its driver starts. */
export function frozenTeams(model: RunModel): Map<string, LiveTeam> {
  return new Map(Object.entries(projectModel(model)).map(([token, projection]) => [token, { project: () => projection }]));
}

/** The driver kind of a node definition, from its documents: a team node, or the driver of a leaf's implementation. */
export function driverKindOf(model: RunModel, node: string): string {
  const document = model.object(node) as { format: string; implementation?: string };
  if (document.format === "pelagus-team-node/1") return "team";
  return (model.object(document.implementation!) as { driver: { kind: string } }).driver.kind;
}
