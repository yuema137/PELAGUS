/**
 * The `team` driver: a node whose work is its members. The scheduler picks the
 * next ready hyperedge, the hyperedge fires, and each head it delivered to is
 * invoked once with that delivery. The team succeeds when something was
 * delivered to its `output`; otherwise it fails with class `no_output`, naming
 * the first cause and taking its blame.
 */
import { failures } from "../failures.js";
import { fire, type FiringResult } from "../firing/fire.js";
import { throwIfStopping } from "../interrupt.js";
import { membersPath } from "../journal/model.js";
import { BOUNDARY, type LoadedHyperedge, type LoadedTeam } from "../model.js";
import { schedulerFor } from "../schedule/scheduler.js";
import { TeamStates } from "../schedule/states.js";
import type { SchemaValidator } from "../validate.js";
import type { Attempt, DriverAdapter, DriverReport, Engine } from "./adapter.js";

export const teamDriver: DriverAdapter = {
  kind: "team",
  onInterrupted: "continue",
  async run(attempt: Attempt, engine: Engine): Promise<DriverReport> {
    const team = attempt.node.team;
    if (!team) throw new Error(`team driver given a ${attempt.node.definition.driver.kind} node`);
    const states = new TeamStates(attempt.input, attempt.started, Object.keys(team.instances));
    engine.teams.set(attempt.started, states);
    const scope: TeamScope = { team, members: membersPath(attempt.path, attempt.attempt), parent: attempt.started, validator: attempt.node.validator, states };
    const scheduleError = await runMembers(scope, engine);
    const evidence = { notes: scheduleError ? [scheduleError] : [] };
    const output = states.output();
    if (output) return { result: { state: "succeeded", output: output.value }, evidence };
    const cause = states.noOutputCause();
    const why = scheduleError ?? cause?.message ?? "no hyperedge delivered to the output";
    const failure = failures.noOutput(`nothing was delivered to the output: ${why}`, cause?.blame ?? "node");
    return { failure, ...(cause ? { cause } : {}), evidence };
  },
};

/** One attempt of a team: where its members and firings live, and their live states. */
interface TeamScope {
  team: LoadedTeam;
  /** Prefix of member and firing paths: the team's path, with `#a` from its attempt 2. */
  members: string;
  /** Token of the team attempt: the parent of its members' attempts and of its firings. */
  parent: string;
  validator: SchemaValidator;
  states: TeamStates;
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
    states.fired.add(hyperedge.definition.id);
    await invokeHeads(scope, firing, engine);
  }
}

/** One invocation per delivery, in head order; a head not delivered to takes the firing's state and cause. */
async function invokeHeads(scope: TeamScope, firing: FiringResult, engine: Engine): Promise<void> {
  for (const delivery of firing.deliveries) {
    if (delivery.status !== "delivered") {
      scope.states.notDelivered(delivery, firing.cause);
      continue;
    }
    if (delivery.head === BOUNDARY.output) {
      scope.states.deliverOutput(delivery.value);
      continue;
    }
    const instance = scope.team.instances[delivery.head]!;
    const path = `${scope.members}/${delivery.head}`;
    const outcome = await engine.invoke({ node: instance.node, path, input: delivery.value, attempts: instance.attempts, firing: firing.id, parent: scope.parent });
    scope.states.invoked(delivery.head, path, outcome);
  }
}
