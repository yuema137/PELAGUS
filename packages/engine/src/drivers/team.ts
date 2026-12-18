/**
 * The `team` driver: a node whose work is its members. The scheduler picks the
 * next ready hyperedge, the hyperedge fires, and each head it delivered to is
 * invoked once with that delivery. The team succeeds when something was
 * delivered to its `output`; otherwise it fails with class `no_output`, naming
 * the first cause and taking its blame.
 *
 * A team attempt a resume continues starts from its states in the journal:
 * it first finishes the member invocation in progress and the deliveries no
 * invocation took yet, in the order the uninterrupted run would have, then
 * the scheduler goes on as usual. Finished members and committed firings are
 * not run again.
 */
import { failures } from "../failures.js";
import { fire } from "../firing/fire.js";
import { throwIfStopping } from "../interrupt.js";
import { membersPath, type RunModel, type TeamAttempt } from "../journal/model.js";
import { recordedInvocation, unfinishedMembers } from "../resume/start.js";
import type { LoadedHyperedge, LoadedTeam } from "../model.js";
import { schedulerFor } from "../schedule/scheduler.js";
import { TeamStates } from "../schedule/states.js";
import type { SchemaValidator } from "../validate.js";
import type { Attempt, DriverAdapter, DriverReport, Engine, PriorAttempts } from "./adapter.js";

export const teamDriver: DriverAdapter = {
  kind: "team",
  onInterrupted: "continue",
  async run(attempt: Attempt, engine: Engine): Promise<DriverReport> {
    const team = attempt.node.team;
    if (!team) throw new Error(`team driver given a ${attempt.node.definition.driver.kind} node`);
    const ids = Object.keys(team.instances);
    const states = attempt.resume ? TeamStates.fromModel(attempt.resume.team, attempt.resume.model, ids) : new TeamStates({ value: attempt.input }, attempt.started, ids);
    engine.teams.set(attempt.started, states);
    const recorded = attempt.resume ? (path: string) => recordedInvocation(attempt.resume!.model, path) : undefined;
    const scope: TeamScope = { team, members: membersPath(attempt.path, attempt.attempt), parent: attempt.started, validator: attempt.node.validator, states, ...(recorded ? { recorded } : {}) };
    if (attempt.resume) await finishUnfinished(scope, attempt.resume.model, attempt.resume.team, engine);
    return teamReport(states, await runMembers(scope, engine));
  },
};

/**
 * What a team attempt reports from its states: succeeded with what reached
 * its output, or failed `no_output` naming the first cause (or the
 * scheduler's error) and taking its blame. Also how a run driven from outside
 * ends its root.
 */
export function teamReport(states: TeamStates, scheduleError?: string): DriverReport {
  const evidence = { notes: scheduleError ? [scheduleError] : [] };
  const output = states.output();
  if (output) return { result: { state: "succeeded", output: output.value }, evidence };
  const cause = states.noOutputCause();
  const why = scheduleError ?? cause?.message ?? "no hyperedge delivered to the output";
  const failure = failures.noOutput(`nothing was delivered to the output: ${why}`, cause?.blame ?? "node");
  return { failure, ...(cause ? { cause } : {}), evidence };
}

/** One attempt of a team: where its members and firings live, and their live states. */
interface TeamScope {
  team: LoadedTeam;
  /** Prefix of member and firing paths: the team's path, with `#a` from its attempt 2. */
  members: string;
  /** Token of the team attempt: the parent of its members' attempts and of its firings. */
  parent: string;
  validator: SchemaValidator;
  states: TeamStates;
  /** In a continued attempt: what is recorded at a member path, so a new invocation there is numbered after attempts a resume excluded. */
  recorded?: (path: string) => PriorAttempts;
}

/** Fires hyperedges until the scheduler is done; returns the scheduler's error, if it stopped on one. */
async function runMembers(scope: TeamScope, engine: Engine): Promise<string | undefined> {
  const { team, states } = scope;
  const schedule = schedulerFor(team.schedule);
  const isReady = (h: LoadedHyperedge) => h.definition.from.every((t) => states.state(t.instance) !== "pending");
  for (;;) {
    const next = schedule(team, { fired: states.fired, isReady });
    if (next.done) return undefined;
    if ("error" in next) return next.error;
    throwIfStopping(engine.stop);
    const hyperedge = next.hyperedge;
    const firing = await fire({
      hyperedge,
      hyperedgeDigest: engine.identity.digestOf(hyperedge),
      path: `${scope.members}/${hyperedge.definition.id}`,
      parent: scope.parent,
      sourceOf: states.sourceOf,
      validator: scope.validator,
      engine,
    });
    await invokeHeads(scope, states.recordFiring(hyperedge.definition.id, firing), firing.id, engine);
  }
}

/** The member invocations a continued team attempt left unfinished, each continued from what is recorded at its path. */
async function finishUnfinished(scope: TeamScope, model: RunModel, recorded: TeamAttempt, engine: Engine): Promise<void> {
  for (const member of unfinishedMembers(recorded, model)) {
    throwIfStopping(engine.stop);
    const instance = scope.team.instances[member.instance]!;
    const request = { node: instance.node, path: member.path, input: member.input, attempts: instance.attempts, firing: member.firing, parent: scope.parent };
    scope.states.invoked(member.instance, member.path, await engine.invoke({ ...request, prior: member.recorded }));
  }
}

/** One invocation per delivery to a member, in head order. */
async function invokeHeads(scope: TeamScope, delivered: { head: string; value: unknown }[], firing: string, engine: Engine): Promise<void> {
  for (const { head, value } of delivered) {
    const instance = scope.team.instances[head]!;
    const path = `${scope.members}/${head}`;
    const prior = scope.recorded?.(path);
    const request = { node: instance.node, path, input: value, attempts: instance.attempts, firing, parent: scope.parent };
    const outcome = await engine.invoke(prior && prior.recorded > 0 ? { ...request, prior } : request);
    scope.states.invoked(head, path, outcome);
  }
}
