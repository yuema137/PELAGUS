/**
 * `resumeRun`: continues a run that stopped before its end, from its journal,
 * without running again what finished. The run is taken up (`take-up.ts`),
 * then its root continues to its end exactly as `runTeam` drives a new run:
 * an open root attempt continues in place, one that ended has its end
 * recorded, and a root whose attempts a resume ran again starts anew.
 */
import type { InvocationOutcome } from "../drivers/adapter.js";
import type { StopSources } from "../interrupt.js";
import { nextAttempt } from "../journal/attempts.js";
import { countedAttempts, rootPath, type RunModel } from "../journal/model.js";
import { endRun, type RunResult } from "../run.js";
import { recordedInvocation } from "./start.js";
import { type TakeUpOptions, takeUpRun } from "./take-up.js";

export type ResumeOptions = TakeUpOptions & StopSources;

export { ResumeRefused } from "./take-up.js";

/** Resumes the run in `runDir`. Refusals throw `ResumeRefused` (or the lock's or the manifest's error) with nothing written. */
export async function resumeRun(runDir: string, options: ResumeOptions = {}): Promise<RunResult> {
  return takeUpRun(runDir, options, ({ engine, model, node }) => {
    const path = rootPath(model);
    const prior = recordedInvocation(model, path);
    const first = model.invocations.get(path)![0]!.started.entry;
    const request = { node, path, input: model.value(first, "input"), attempts: 1, firing: null, parent: null, prior };
    const over = !prior.open && prior.history.length > 0 && nextAttempt(prior.history, request.attempts).done;
    return endRun(engine, over ? async () => recordedOutcome(model, path) : () => engine.invoke(request));
  });
}

/** The root's last counted attempt, as recorded: its end is what the run ended with. */
function recordedOutcome(model: RunModel, path: string): InvocationOutcome {
  const end = countedAttempts(model.invocations.get(path)!, model).at(-1)!.ended!;
  const output = model.value(end.entry, "output");
  return { state: end.entry.state, ...(output !== undefined ? { output } : {}), ...(end.entry.failure ? { failure: end.entry.failure } : {}), record: end.digest };
}
