/** Running a node manifest: load and check it, open the run, invoke the node once on the given input, and record how the run ended. */
import type { RunRecord } from "@pelagus/spec";
import type { InvocationOutcome } from "./drivers/adapter.js";
import { now, type OpenOptions, openRun, stoppable } from "./engine.js";
import { type StopSources, throwIfStopping, withStopSources } from "./interrupt.js";
import { invoke } from "./invoke.js";
import { loadManifestOrThrow } from "./load/index.js";

export interface RunOptions extends OpenOptions, StopSources {}

export interface RunResult {
  run: RunRecord;
  /** Directory of this run. */
  dir: string;
  /** How the invocation of the node ended; `outcome.record` is the digest of its last `invocation_ended` entry. */
  outcome: InvocationOutcome;
}

/**
 * Runs the node in `manifestPath` (usually a team) on `input` and records
 * everything under `options.runsDir`. A manifest with load problems throws a
 * ConfigError before anything runs. A run stopped from outside never records
 * an end of its own (see `interrupt.ts`).
 */
export async function runTeam(manifestPath: string, input: unknown, options: RunOptions): Promise<RunResult> {
  const node = loadManifestOrThrow(manifestPath);
  const engine = openRun(node, options, invoke);
  const startedAt = now();
  try {
    const outcome = await withStopSources(stoppable(engine), options, async () => {
      const outcome = await invoke({ node, path: node.definition.id, input, attempts: 1, firing: null, parent: null }, engine);
      throwIfStopping(engine.stop);
      engine.run.append({ kind: "run_ended", at: now(), state: outcome.state === "succeeded" ? "succeeded" : "failed" });
      engine.checkJournal?.();
      return outcome;
    });
    const run: RunRecord = {
      id: engine.run.id,
      node: node.definition.id,
      manifest: node.path,
      status: outcome.state === "succeeded" ? "succeeded" : "failed",
      startedAt,
      endedAt: now(),
      ...(outcome.failure ? { error: `${outcome.failure.class}: ${outcome.failure.message}` } : {}),
    };
    return { run, dir: engine.run.dir, outcome };
  } finally {
    // This process lets go of the run however it ends; a stop has already done so.
    engine.run.release();
  }
}
