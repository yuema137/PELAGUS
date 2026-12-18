/**
 * `pelagus end`: ends a run driven from outside. Its root ends as a team
 * does (`teamReport`): succeeded with what a hand-off delivered to the team's
 * output, checked against the team's output schema; or failed `no_output`
 * naming the first cause, when a hand-off to the output fired and did not
 * deliver. `--failed <message>` always ends it failed, in the caller's words
 * (class `stopped_by_orchestrator`). With nothing handed to the output and
 * no `--failed`, it is refused: the caller should hand something on, or say
 * why it stops. Then `run_ended`, with who ended it and the reason stated.
 * A run whose root ended and whose closing entry is missing (an `end` that
 * died between the two) is completed by `end` with that entry alone.
 */
import type { CallResult } from "@pelagus/spec";
import { teamReport } from "../drivers/team.js";
import { now } from "../engine.js";
import { UseRefused } from "../errors.js";
import { failures } from "../failures.js";
import { decide, endAttempt } from "../invoke.js";
import { teamHyperedges } from "../read-run.js";
import { callAnswer } from "./answer.js";
import { type HeldRun, type UseOptions, useRun } from "./use.js";

export interface EndOutsideOptions extends UseOptions {
  /** End the run failed, with this message. */
  failed?: string;
  /** Why the caller ends it, in its own words. */
  reason?: string;
}

export async function endOutside(runDir: string, options: EndOutsideOptions = {}): Promise<CallResult> {
  let before = 0;
  try {
    await useRun(runDir, options, async (held) => {
      before = held.before;
      end(held, options);
    });
  } catch (err) {
    if (!(err instanceof UseRefused && err.closedAt !== undefined)) throw err;
    return callAnswer(runDir, "end", err.closedAt - 1);
  }
  return callAnswer(runDir, "end", before);
}

function end(held: HeldRun, options: EndOutsideOptions): void {
  if (options.failed === undefined && !held.root.output && !held.root.notDelivered) {
    const toOutput = teamHyperedges(held.model, held.root).filter((h) => h.definition.to.some((head) => head.instance === "output")).map((h) => h.id);
    const fire = toOutput.length > 0 ? `fire ${toOutput.join(" or ")}, then end` : "this team has no hand-off to its output";
    throw new UseRefused(`nothing has been handed to the team's output: ${fire}; or end it with --failed <why>`);
  }
  const engine = held.engine();
  const report = options.failed === undefined ? teamReport(held.states()) : { failure: failures.stoppedByOrchestrator(options.failed), evidence: { notes: [] } };
  const root = held.root.started;
  const decision = decide(report, held.node);
  endAttempt(root.entry.path, root.entry.attempt, root.digest, decision, report.evidence, { files: null, logs: { stdout: null, stderr: null } }, engine);
  engine.faults.at("before-open-run-ended");
  const reason = options.reason !== undefined ? { stated_reason: options.reason } : {};
  engine.run.append({ kind: "run_ended", at: now(), state: decision.state === "succeeded" ? "succeeded" : "failed", by: held.by(), ...reason });
}
