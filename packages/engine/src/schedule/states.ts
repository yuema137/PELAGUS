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

  /** `started` is the digest of the team attempt's invocation_started entry, which holds the input. */
  constructor(input: unknown, started: string, instances: string[]) {
    this.sources.set(BOUNDARY.input, { state: "succeeded", value: input, record: started });
    for (const id of instances) this.sources.set(id, "pending");
  }

  /**
   * The states of a team attempt as its journal left them. A cause is rebuilt
   * from what the journal holds: an invocation's own failure, or the firing
   * that did not deliver; the inner first cause of a nested team's failure is
   * not recorded, so a message after a resume names the nested team instead.
   */
  static fromModel(attempt: TeamAttempt, model: RunModel, instances: string[]): TeamStates {
    const states = new TeamStates(model.value(attempt.started.entry, "input"), attempt.started.digest, instances);
    for (const id of attempt.firings.keys()) states.fired.add(id);
    for (const [id, outcome] of attempt.instances) states.sources.set(id, sourceFrom(id, outcome, attempt));
    if (attempt.output) states.deliverOutput(attempt.output.value);
    const notOut = [...attempt.firings.values()].find((f) => f.entry.deliveries.some((d) => d.head === BOUNDARY.output && d.status !== "delivered"));
    if (notOut) states.outputCause = firingCause(notOut.entry);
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

  /** Records a head that a firing did not deliver to (skipped or blocked), with the firing's cause. */
  notDelivered(delivery: Delivery, cause: Cause | undefined): void {
    const state = delivery.status === "blocked" ? "blocked" : "skipped";
    if (delivery.head === BOUNDARY.output) this.outputCause = cause;
    else this.sources.set(delivery.head, { state, ...(cause ? { cause } : {}) });
  }

  deliverOutput(value: unknown): void {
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

/** A settled instance as a source: its last attempt's end, or the firing that did not deliver to it. */
function sourceFrom(id: string, outcome: InstanceOutcome, attempt: TeamAttempt): Source {
  const end = outcome.ended;
  if (!end) {
    const firing = [...attempt.firings.values()].find((f) => f.entry.deliveries.some((d) => d.head === id && d.status !== "delivered"));
    return { state: outcome.state, ...(firing ? { cause: firingCause(firing.entry) } : {}) };
  }
  const source: Source = { state: outcome.state, record: end.digest };
  if (outcome.output !== undefined) source.value = outcome.output;
  const failure = end.entry.failure;
  if (failure) {
    source.failure = failure;
    source.cause = { path: end.entry.path, message: `${end.entry.path} ${outcome.state}: ${failure.class}: ${failure.message}`, blame: failure.blame };
  }
  return source;
}

/** The cause a firing that did not deliver carries: its path, its outcome and its reason. */
function firingCause(firing: FiringEntry): Cause {
  return { path: firing.path, message: `${firing.path} ${firing.outcome}: ${firing.reason ?? "it did not deliver"}`, blame: "node" };
}
