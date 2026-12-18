/**
 * Schedulers decide which hyperedge fires next. Every kind uses the same two
 * engine operations (fire a hyperedge, invoke a head), so the records do not
 * depend on the kind. A new kind is one more entry in `schedulers`.
 *
 * `none` is a team with no scheduler of ours, driven from outside one use at
 * a time; the loader refuses to run it or to use it as a member, so it is
 * never scheduled.
 */
import type { Schedule } from "@pelagus/spec";
import { graph } from "./graph.js";
import { sequence } from "./sequence.js";
import type { Next, Scheduler } from "./types.js";

function none(): Next {
  throw new Error("a team with schedule none has no scheduler of ours and is never scheduled");
}

const schedulers: Record<Schedule["kind"], Scheduler> = { graph, sequence, none };

export function schedulerFor(schedule: Schedule): Scheduler {
  return schedulers[schedule.kind];
}
