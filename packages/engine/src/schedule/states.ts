/**
 * The states of a team's node instances during one attempt of the team, the
 * hyperedges it has fired, and how states propagate: a head not delivered to
 * is skipped, a head whose hyperedge failed or did not fire is blocked, and
 * each carries the first cause so the team can name it.
 */
import type { Delivery, SourceState } from "@pelagus/spec";
import type { InvocationOutcome } from "../drivers/adapter.js";
import type { Cause, Source } from "../firing/types.js";
import type { TeamProjection } from "../journal/differential.js";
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
