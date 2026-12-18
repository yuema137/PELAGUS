/**
 * The states of a team's node instances during one attempt of the team, the
 * hyperedges it has fired, and how states propagate: a head not delivered to
 * is skipped, a head whose hyperedge failed or did not fire is blocked, and
 * each carries the first cause so the team can name it.
 *
 * A team attempt a resume continues starts from the run model instead
 * (`fromModel`): the same sources, the same fired hyperedges, the same output.
 */
import type { Delivery, FiringEntry, SourceState } from "@pelagus/spec";
import type { InvocationOutcome } from "../drivers/adapter.js";
import type { FiringResult } from "../firing/fire.js";
import type { Cause, Source } from "../firing/types.js";
import type { TeamProjection } from "../journal/differential.js";
import type { InstanceOutcome, RunModel, TeamAttempt } from "../journal/model.js";
import { BOUNDARY } from "../model.js";

type State = SourceState | "pending";

export class TeamStates {
  /** Ids of the hyperedges fired in this attempt. */
  readonly fired = new Set<string>();
  private readonly sources = new Map<string, Source | "pending">();
  private delivered: { value: unknown } | undefined;
  private outputCause: Cause | undefined;

  /**
   * `started` is the digest of the team attempt's invocation_started entry,
   * which holds the input. An attempt given no input of its own (the root of
   * a run driven from outside) has no `input` source: each value at its
   * boundary arrives with the firing that takes it.
   */
  constructor(input: { value: unknown } | undefined, started: string, instances: string[]) {
    if (input) this.sources.set(BOUNDARY.input, { state: "succeeded", value: input.value, record: started });
    for (const id of instances) this.sources.set(id, "pending");
  }

  /**
   * The states of a team attempt as its journal left them. Each cause is
   * rebuilt as the engine carried it live: an invocation's own failure, or
   * for a nested team the first cause it carried to its output; for a firing
   * that did not fire, the first cause of its first missing source; for any
   * other firing that did not deliver, its own outcome and reason.
   */
  static fromModel(attempt: TeamAttempt, model: RunModel, instances: string[]): TeamStates {
    const input = model.value(attempt.started.entry, "input");
    const states = new TeamStates(input === undefined ? undefined : { value: input }, attempt.started.digest, instances);
    for (const id of attempt.firings.keys()) states.fired.add(id);
    for (const [id, outcome] of attempt.instances) states.sources.set(id, sourceFrom(outcome, attempt, model));
    if (attempt.output) states.delivered = { value: attempt.output.value };
    if (attempt.notDelivered) states.outputCause = firingCause(attempt.notDelivered.entry, attempt, model);
    return states;
  }

  state(instance: string): State {
    const source = this.sources.get(instance);
    return source === "pending" || source === undefined ? "pending" : source.state;
  }

  /** What a hyperedge sees of a tail; only asked for terminal tails. */
  readonly sourceOf = (instance: string): Source => {
    const source = this.sources.get(instance);
    if (source === undefined || source === "pending") throw new Error(`tail '${instance}' was read before it ended`);
    return source;
  };

  /** Records how an invocation of `instance` (at `path`) ended. */
  invoked(instance: string, path: string, outcome: InvocationOutcome): void {
    const source: Source = { state: outcome.state, record: outcome.record };
    if (outcome.output !== undefined) source.value = outcome.output;
    if (outcome.failure) {
      source.failure = outcome.failure;
      // A failure that began inside the node (a nested team's member) keeps its own first cause.
      source.cause = outcome.cause ?? { path, message: `${path} ${outcome.state}: ${outcome.failure.class}: ${outcome.failure.message}`, blame: outcome.failure.blame };
    }
    this.sources.set(instance, source);
  }

  /**
   * Records a firing of hyperedge `id`: what it handed to the team's output,
   * and each head it did not deliver to (skipped or blocked, with the
   * firing's cause). Returns the member heads it delivered to, in head order,
   * each with its value: what a scheduler of ours invokes next.
   */
  recordFiring(id: string, firing: Pick<FiringResult, "deliveries" | "cause">): { head: string; value: unknown }[] {
    this.fired.add(id);
    const delivered: { head: string; value: unknown }[] = [];
    for (const d of firing.deliveries) {
      if (d.status !== "delivered") this.notDelivered(d, firing.cause);
      else if (d.head === BOUNDARY.output) this.deliverOutput(d.value);
      else delivered.push({ head: d.head, value: d.value });
    }
    return delivered;
  }

  /** Records a head that a firing did not deliver to (skipped or blocked), with the firing's cause. */
  private notDelivered(delivery: Delivery, cause: Cause | undefined): void {
    const state = delivery.status === "blocked" ? "blocked" : "skipped";
    if (delivery.head === BOUNDARY.output) this.outputCause = cause;
    else this.sources.set(delivery.head, { state, ...(cause ? { cause } : {}) });
  }

  private deliverOutput(value: unknown): void {
    this.delivered = { value };
  }

  /** The value delivered to the team's output, if any. */
  output(): { value: unknown } | undefined {
    return this.delivered;
  }

  /** Why nothing reached the output: the first cause, as carried along the hyperedges. */
  noOutputCause(): Cause | undefined {
    return this.outputCause;
  }

  /** This attempt in the shape the differential check compares with the journal. */
  project(): TeamProjection {
    const instances: TeamProjection["instances"] = {};
    for (const [id, source] of this.sources) {
      if (id === BOUNDARY.input || source === "pending") continue;
      instances[id] = { state: source.state, ...(source.value !== undefined ? { output: source.value } : {}) };
    }
    return { fired: [...this.fired].sort(), instances, ...(this.delivered ? { output: this.delivered } : {}) };
  }
}

/** A settled instance as a source: its last attempt's end, or the firing that did not deliver to it. Also what a hand-off fired from outside takes from a use. */
export function sourceFrom(outcome: InstanceOutcome, attempt: TeamAttempt, model: RunModel): Source {
  const end = outcome.ended;
  if (!end) return { state: outcome.state, ...(outcome.firing ? { cause: firingCause(outcome.firing.entry, attempt, model) } : {}) };
  const source: Source = { state: outcome.state, record: end.digest };
  if (outcome.output !== undefined) source.value = outcome.output;
  const failure = end.entry.failure;
  if (failure) {
    source.failure = failure;
    const nested = model.teams.get(end.entry.started);
    const inner = nested?.notDelivered && firingCause(nested.notDelivered.entry, nested, model);
    source.cause = inner ?? { path: end.entry.path, message: `${end.entry.path} ${outcome.state}: ${failure.class}: ${failure.message}`, blame: failure.blame };
  }
  return source;
}

/** The cause a firing that did not deliver carries: for one that did not fire, its first missing source's (as `checkRequire` picks it); else its own outcome and reason. */
function firingCause(firing: FiringEntry, attempt: TeamAttempt, model: RunModel): Cause {
  const own: Cause = { path: firing.path, message: `${firing.path} ${firing.outcome}: ${firing.reason ?? "it did not deliver"}`, blame: "node" };
  if (firing.outcome !== "not_fired") return own;
  const missing = firing.items.filter((i) => !i.optional && i.state !== "succeeded");
  const first = missing.find((i) => i.state !== "skipped") ?? missing[0];
  const outcome = first && attempt.instances.get(first.instance);
  return (outcome && sourceFrom(outcome, attempt, model).cause) ?? own;
}
