/** Running a node manifest: load and check it, open the run, invoke the node once on the given input, and record how the run ended. */
import type { RunRecord } from "@pelagus/spec";
import { checkLaunchFiles, storeLaunchFiles } from "./content/references.js";
import { canonicalJson, EncodingError } from "./digest.js";
import type { InvocationOutcome } from "./drivers/adapter.js";
import { now, type OpenOptions, openRun, stoppable } from "./engine.js";
import { type StopSources, throwIfStopping, withStopSources } from "./interrupt.js";
import { invoke } from "./invoke.js";
import { InputError } from "./errors.js";
import { loadManifestOrThrow } from "./load/index.js";

export interface RunOptions extends OpenOptions, StopSources {
  /** The directory `$file` paths in the input are relative to (the command line gives its current directory); without it the input may not name files. */
  inputFiles?: string;
}

export interface RunResult {
  run: RunRecord;
  /** Directory of this run. */
  dir: string;
  /** How the invocation of the node ended; `outcome.record` is the digest of its last `invocation_ended` entry. */
  outcome: InvocationOutcome;
}

/**
 * Runs the node in `manifestPath` (usually a team) on the `given` input and
 * records everything under `options.runsDir`. A manifest with load problems
 * throws a ConfigError, and an input that cannot be used an InputError,
 * before anything is created. A run stopped from outside never records an
 * end of its own (see `interrupt.ts`).
 */
export async function runTeam(manifestPath: string, given: unknown, options: RunOptions): Promise<RunResult> {
  const node = loadManifestOrThrow(manifestPath);
  checkInput(given, options.inputFiles);
  let input = given;
  const engine = openRun(node, options, invoke, (store) => {
    if (options.inputFiles !== undefined) input = storeLaunchFiles(given, options.inputFiles, store);
  });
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

/** The input must have a canonical form, and every file it names must be readable; otherwise nothing is created. */
function checkInput(input: unknown, inputFiles: string | undefined): void {
  try {
    canonicalJson(input);
  } catch (err) {
    if (err instanceof EncodingError) throw new InputError(`the input cannot be recorded: ${err.message}`);
    throw err;
  }
  const files = checkLaunchFiles(input, inputFiles);
  if (!files.ok) throw new InputError(files.problem);
}
