/**
 * Schedulers decide which hyperedge fires next. Every kind uses the same two
 * engine operations (fire a hyperedge, invoke a head), so the records do not
 * depend on the kind. A new kind is one more entry in `schedulers`.
 */
import type { Schedule } from "@pelagus/spec";
import { graph } from "./graph.js";
import { sequence } from "./sequence.js";
import type { Scheduler } from "./types.js";

const schedulers: Record<Schedule["kind"], Scheduler> = { graph, sequence };

export function schedulerFor(schedule: Schedule): Scheduler {
  return schedulers[schedule.kind];
}
