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
import { BOUNDARY, type LoadedHyperedge, type LoadedTeam } from "../model.js";
import { schedulerFor } from "../schedule/scheduler.js";
import { TeamStates } from "../schedule/states.js";
import type { SchemaValidator } from "../validate.js";
import type { Attempt, DriverAdapter, DriverReport, Engine } from "./adapter.js";

export const teamDriver: DriverAdapter = {
  kind: "team",
  async run(attempt: Attempt, engine: Engine): Promise<DriverReport> {
    const team = attempt.node.team;
    if (!team) throw new Error(`team driver given a ${attempt.node.definition.driver.kind} node`);
    const states = new TeamStates(attempt.input, Object.keys(team.instances));
    const scheduleError = await runMembers(team, attempt.path, attempt.node.validator, states, engine);
    const evidence = { notes: scheduleError ? [scheduleError] : [] };
    const output = states.output();
    if (output) return { result: { state: "succeeded", output: output.value }, evidence };
    const cause = states.noOutputCause();
    const why = scheduleError ?? cause?.message ?? "no hyperedge delivered to the output";
    const failure = failures.noOutput(`nothing was delivered to the output: ${why}`, cause?.blame ?? "node");
    return { failure, ...(cause ? { cause } : {}), evidence };
  },
};

/** Fires hyperedges until the scheduler is done; returns the scheduler's error, if it stopped on one. */
async function runMembers(team: LoadedTeam, path: string, validator: SchemaValidator, states: TeamStates, engine: Engine): Promise<string | undefined> {
  const schedule = schedulerFor(team.schedule);
  const fired = new Set<string>();
  const isReady = (h: LoadedHyperedge) => h.definition.from.every((t) => states.state(t.instance) !== "pending");
  for (;;) {
    const next = schedule(team, { fired, isReady });
    if (next.done) return undefined;
    if ("error" in next) return next.error;
    throwIfStopping(engine.stop);
    const id = next.hyperedge.definition.id;
    const firing = await fire({ hyperedge: next.hyperedge, path: `${path}/${id}`, sourceOf: states.sourceOf, store: engine.store, groups: engine.groups, stop: engine.stop, validator, log: engine.log });
    fired.add(id);
    await invokeHeads(team, path, firing, states, engine);
  }
}

/** One invocation per delivery, in head order; a head not delivered to takes the firing's state and cause. */
async function invokeHeads(team: LoadedTeam, path: string, firing: FiringResult, states: TeamStates, engine: Engine): Promise<void> {
  for (const delivery of firing.deliveries) {
    if (delivery.status !== "delivered") {
      states.notDelivered(delivery, firing.cause);
      continue;
    }
    if (delivery.head === BOUNDARY.output) {
      states.deliverOutput(delivery.value);
      continue;
    }
    const instance = team.instances[delivery.head]!;
    const headPath = `${path}/${delivery.head}`;
    const outcome = await engine.invoke({ node: instance.node, path: headPath, input: delivery.value, attempts: instance.attempts, firing: firing.record });
    states.invoked(delivery.head, headPath, outcome);
  }
}
